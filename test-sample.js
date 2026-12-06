// Sample JavaScript file to test CodeGuardian AI
// This file contains several issues that should be detected

function divide(a, b) {
    return a / b;  // Potential division by zero
}

var oldStyle = "using var instead of const";  // Should recommend const/let

if (user == null) {  // Should recommend strict equality
    console.log("User not found");  // Console statement
}

function processHTML(input) {
    document.getElementById("content").innerHTML = input;  // XSS vulnerability
}

function riskyFunction() {
    var result = eval("2 + 2");  // Dangerous eval usage
    return result;
}

var users = ["Alice", "Bob"];
console.log(users[5]);  // Array bounds issue

// TypeScript-specific issues (if opened as .ts file)
function noReturnType(x, y) {
    return x + y;
}

var anyType: any = "should avoid any";